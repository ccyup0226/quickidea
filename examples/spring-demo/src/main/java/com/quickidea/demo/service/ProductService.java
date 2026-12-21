package com.quickidea.demo.service;

import com.quickidea.demo.framework.QuickSpring.Service;
import com.quickidea.demo.model.Product;
import com.quickidea.demo.repository.ProductRepository;

import java.util.Comparator;
import java.util.List;
import java.util.Optional;

/**
 * Business service for managing QuickShop catalog products and inventory.
 */
@Service
public class ProductService {
    private final ProductRepository productRepository;

    public ProductService(ProductRepository productRepository) {
        this.productRepository = productRepository;
    }

    public List<Product> listProducts() {
        return productRepository.findAll()
                .stream()
                .sorted(Comparator.comparing(Product::getId))
                .toList();
    }

    public Optional<Product> findById(Long id) {
        return productRepository.findById(id);
    }

    public Product createProduct(String name, String category, double price, int stock) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("Product name must not be blank");
        }
        if (price < 0) {
            throw new IllegalArgumentException("Product price cannot be negative");
        }
        // TODO: Emit inventory-created domain event when message broker is wired
        Product product = new Product(null, name.trim(), category == null ? "General" : category.trim(), price, Math.max(0, stock));
        return productRepository.save(product);
    }

    public boolean removeProduct(Long id) {
        return productRepository.deleteById(id);
    }

    public double calculateTotalInventoryValue() {
        return productRepository.findAll()
                .stream()
                .mapToDouble(p -> p.getPrice() * p.getStock())
                .sum();
    }
}
