package com.quickidea.demo;

import com.quickidea.demo.controller.ProductController;
import com.quickidea.demo.framework.QuickSpring;
import com.quickidea.demo.framework.QuickSpring.SpringBootApplication;
import com.quickidea.demo.repository.ProductRepository;
import com.quickidea.demo.service.ProductService;

/**
 * Main Spring-style application entry point.
 * Click the green Play icon in the gutter or press Shift+F10 to compile & launch instantly!
 */
@SpringBootApplication
public class QuickShopApplication {

    public static void main(String[] args) throws Exception {
        ProductRepository repository = new ProductRepository();
        ProductService service = new ProductService(repository);
        ProductController controller = new ProductController(service);

        int port = 8085;
        QuickSpring.run(QuickShopApplication.class, port, controller);
    }
}
